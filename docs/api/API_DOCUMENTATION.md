# IntentOS API Reference

## 1. Overview

The IntentOS Express router is mounted at `/api/intent-os` in `intentos-backend/src/app.ts`, with a public health endpoint at `GET /health`.

In local dashboard development (`apps/dashboard/vite.config.ts`), Vite proxies:
- `/api/v3/admin/intent-os/*` → `http://localhost:4000/api/intent-os/*` (injecting `X-IntentOS-Auth-Mode: user_jwt`).

## 2. Authentication

All `/api/intent-os/*` endpoints require [`requireIntentOsAuth`](../../intentos-backend/src/middleware/auth.ts) headers:

| Header | Required | Accepted Values | Notes |
| :--- | :--- | :--- | :--- |
| `X-IntentOS-Auth-Mode` | Yes | `user_jwt` \| `service` | Missing/other values return `400 validation_error`. |
| `Authorization` | Yes | `Bearer <token>` | No whitespace/control chars. Must be a 3-segment JWT in `user_jwt` mode; must match `INTENTOS_API_TOKEN` in `service` mode. |
| `X-Spree-Store-Id` | In `user_jwt` mode | Non-empty store ID string | No commas, whitespace, or control chars. |

> [!IMPORTANT]
> Conversation endpoints (`/conversations*`) and controlled-action endpoints (`/actions*`) require a verified `user_jwt` principal. `service` mode is restricted to read-only `/query` requests.

## 3. Query API

### `POST /api/intent-os/query`

Executes a natural-language business query, workflow, clarification resolution, or controlled-action preview.

**Request Schema (`QueryBodySchema`):**

```json
{
  "prompt": "Show top 5 products by revenue this month",
  "context_id": "550e8400-e29b-41d4-a716-446655440000",
  "investigation_track": "auto"
}
```

- `prompt` (string, required): trimmed, `1..500` characters.
- `context_id` (string UUID, optional): continues an existing conversation in `user_jwt` mode.
- `investigation_track` (enum, optional): `'auto' | 'products' | 'orders' | 'payments' | 'fulfillment'`.

**Success Response (`200 OK`):** Returns one of the `IntentOSResponse` union variants (`intent` discriminator):
- `compare_top_products` (`ProductIntelligenceResponse`)
- `investigate_orders` (`OrderIntelligenceResponse`)
- `investigate_payments` (`PaymentInvestigationResponse`)
- `execute_workflow` (`WorkflowExecutionResponse`)
- `action_preview` (`ActionPreviewResponse`)
- `clarification_required` (`ClarificationRequiredResponse`)

**Example `clarification_required` Response (`200 OK`):**

```json
{
  "intent": "clarification_required",
  "status": "clarification_required",
  "code": "ambiguous_order_investigation",
  "question": "Which orders would you like to inspect?",
  "missing_fields": ["order_filter"],
  "possible_interpretations": [
    {
      "intent": "investigate_orders",
      "label": "Unfulfilled orders",
      "description": "Show orders waiting for fulfilment",
      "example_prompt": "Show unfulfilled orders"
    }
  ],
  "suggested_prompts": ["Show unfulfilled orders"],
  "authorization_context": {
    "spree_auth_mode": "user_jwt",
    "per_user_rbac_propagated": true
  }
}
```

**Unsupported Intent Error (`422 Unprocessable Entity`):**

```json
{
  "error": {
    "code": "unsupported_intent",
    "message": "I can't help with that request yet. Try asking about products, orders, payments, or fulfillment.",
    "details": {
      "suggestions": [
        {
          "label": "Top selling products",
          "prompt": "Show top selling products this month"
        }
      ]
    }
  }
}
```

## 4. Conversation API

### `GET /api/intent-os/conversations`

Lists non-expired conversations owned by the authenticated `(store_id, verified_user_id)` principal.

- **Query params (`ListConversationsQuerySchema`)**:
  - `limit` (integer, optional, `1..50`)
  - `offset` (integer, optional, `>= 0`)

### `GET /api/intent-os/conversations/:contextId/messages`

Retrieves persisted messages for an owned conversation.

- **Path params (`ConversationParamsSchema`)**: `contextId` (valid UUID).
- **Query params (`MessagesQuerySchema`)**:
  - `limit` (integer, optional, `1..40`)
  - `before_sequence` (integer, optional, `>= 1`) — cursor for loading older messages.

Contexts expire after 48 hours (`DEFAULT_CONTEXT_LIMITS.ttlMs`), with up to 10 contexts per `(store_id, verified_user_id)` and up to 40 messages per context.

## 5. Controlled Action API

Controlled action previews are created by `POST /api/intent-os/query` when a write intent (`propose_action`) is parsed. There is no separate `POST /actions/preview` route.

### `POST /api/intent-os/actions/:actionId/confirm`

Confirms and executes a `pending_confirmation` action.

- **Path params**: `actionId` (non-empty string).
- **Request Body (`ConfirmActionBodySchema`, `.strict()`)**:

```json
{
  "payload_hash": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}
```

`payload_hash` must be a 64-character lowercase hex SHA-256 hash matching the stored preview. Returns `ActionExecutionResponse` (`intent: "action_execution"`).

### `POST /api/intent-os/actions/:actionId/cancel`

Cancels a `pending_confirmation` action (`status: "canceled"`).

- **Path params**: `actionId` (non-empty string).

### `POST /api/intent-os/actions/:actionId/reconcile`

Reconciles an action in `uncertain` status by querying current Spree Admin API state without re-executing the write operation.

- **Path params**: `actionId` (non-empty string).

### `GET /api/intent-os/actions`

Lists controlled-action audit history owned by the authenticated `(store_id, verified_user_id)` principal.

- **Query params (`ListConversationsQuerySchema`)**: `limit` (`1..50`), `offset` (`>= 0`).

## 6. Error Reference

All errors follow `{ error: { code, message, details? } }`:

| HTTP Status | Error `code` | Cause |
| :--- | :--- | :--- |
| `400` | `validation_error` | Zod schema failure or missing/invalid `X-IntentOS-Auth-Mode` / `X-Spree-Store-Id` |
| `400` | `invalid_json` | Malformed JSON body |
| `401` | `unauthorized` | Missing/invalid bearer token, malformed JWT, or service token used in `user_jwt` mode |
| `422` | `unsupported_intent` | Prompt cannot be mapped to a supported operation (includes `details.suggestions`) |
| `502` / `504` / upstream | `spree_api_error` | Spree Admin API error, network failure, or timeout |
| `503` | `configuration_error` | Missing/invalid backend environment configuration |
| `500` | `internal_error` | Unexpected internal error |

## 7. Workflow Responses

`WorkflowExecutionResponse` (`intent: "execute_workflow"`) reports:
- `status`: `'completed' | 'partial' | 'failed' | 'uncertain'`
- `steps`: Array of `WorkflowStepResult`, each with `status: 'pending' | 'running' | 'completed' | 'failed' | 'blocked' | 'skipped' | 'uncertain'`, `depends_on`, `required_permissions`, `duration_ms`, `summary`, and optional sanitized `error`.
- `result`: Aggregated workflow output (for `prioritized_fulfillment_plan`, prioritized order items with payment/stock readiness flags).
- `explanation` & `limitations`: Plain-language descriptions of completed work and unavailable enrichment.

## 8. API Security

- Every `user_jwt` request is verified against Spree `/api/v3/admin/me` and `/api/v3/admin/store`.
- Store scoping is enforced via `X-Spree-Store-Id` and SQLite `(store_id, verified_user_id)` ownership filters.
- Write operations require explicit preview, unexpired TTL, and SHA-256 `payload_hash` confirmation, and are never auto-retried on uncertain timeouts.
