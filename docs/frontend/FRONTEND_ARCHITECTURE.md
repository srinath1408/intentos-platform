# IntentOS Frontend Architecture

## 1. Overview

`apps/dashboard` is a React 19 + TypeScript + Vite 8 application built on `@spree/dashboard`, `@spree/dashboard-core`, `@spree/dashboard-ui`, `@tanstack/react-router`, and `@tanstack/react-query`.

IntentOS integrates into the dashboard navigation and routing via [`apps/dashboard/src/plugins.ts`](../../apps/dashboard/src/plugins.ts), registering:
- `/intent-os` (`IntentOsPage`) — primary natural-language operations workspace.
- `/intent-os/payments` (`IntentOsPaymentsPage`) — dedicated payment investigation view.

Customer-facing branding is applied without modifying `node_modules/@spree/*`:
- [`apps/dashboard/vite.config.ts`](../../apps/dashboard/vite.config.ts) aliases `@spree/dashboard` auth-shell imports to [`intentos-auth-shell.tsx`](../../apps/dashboard/src/components/intent-os/intentos-auth-shell.tsx) for an IntentOS-branded login experience.
- [`apps/dashboard/src/locales/en.json`](../../apps/dashboard/src/locales/en.json) overrides login and setup titles.
- [`apps/dashboard/index.html`](../../apps/dashboard/index.html) and [`apps/dashboard/public/favicon.svg`](../../apps/dashboard/public/favicon.svg) provide the IntentOS page title and icon.

## 2. Main UI Areas

- **Welcome & Empty State (`IntentOsView`)**: Displays `"Welcome to IntentOS."`, supporting copy, and four compact suggestion cards (`Product Insights`, `Order Operations`, `Payment Insights`, `Fulfilment Planning`) that populate the composer without auto-submitting. Hidden once a conversation starts or results/errors appear.
- **Natural-Language Composer**: Sticky bottom input with keyboard submit (`Enter` to send, `Shift+Enter` for newline), track-aware placeholder text, and submit validation (`validateIntentPrompt`).
- **Investigation Track Selector**: Allows switching between `auto`, `products`, `orders`, `payments`, and `fulfillment`.
- **Conversation History & New Conversation**: Toggleable history drawer (`History` button) loading persisted conversations lazily, paired with `New Conversation` and `Close` actions.
- **Structured Results, Clarification & Recovery**: Renders answer-first business results, clickable clarification options, and failed-query recovery suggestions.
- **Controlled-Action Preview & Execution Status**: Renders `ActionPreviewCard` (target details, precondition checks, `Confirm` / `Cancel`) and `ActionExecutionCard` (before/after verification, step statuses, and uncertain-outcome guidance).

## 3. Component Organization

| File | Exported Symbols / Responsibility |
| :--- | :--- |
| `apps/dashboard/src/pages/intent-os.tsx` | `IntentOsPage`, `IntentOsView`, `INVESTIGATION_TRACK_OPTIONS`, `getTrackPlaceholder`, `replaceRetriedFailedPair`, `mergePersistedAndFailedMessages`. Coordinates query submission, conversation history, product ranking results, and welcome state. |
| `apps/dashboard/src/pages/intent-os-payments.tsx` | `IntentOsPaymentsPage`, `IntentOsPaymentsView`, `PaymentInvestigationResults`. Dedicated payment investigation view and reusable payment result renderer (outcome filters, sanitized attempts). |
| `apps/dashboard/src/components/intent-os/order-intelligence-results.tsx` | `OrderIntelligenceResults`. Renders order lookup/list summaries, totals, line items, and fulfilment status. |
| `apps/dashboard/src/components/intent-os/workflow-results.tsx` | `WorkflowResults`. Renders prioritized fulfilment plans, explicit partial-result notices, and step-level status (`completed`, `blocked`, `failed`, `skipped`, `uncertain`). |
| `apps/dashboard/src/components/intent-os/action-preview-card.tsx` | `ActionPreviewCard`, `ActionExecutionCard`. Renders controlled-action previews, SHA-256 confirmation/cancellation controls, and post-action verification results. |
| `apps/dashboard/src/components/intent-os/failed-query-card.tsx` | `FailedQueryCard`. Renders user-friendly error explanations and clickable read-only recovery suggestions. |
| `apps/dashboard/src/components/intent-os/product-methodology.ts` | `formatReportingPreset`, `formatReportingPeriodRange`, `formatReportCutoffTimestamp`, `getProductRankingSummary`. Formats reporting periods in the store timezone using natural business language. |
| `apps/dashboard/src/components/intent-os/intentos-auth-shell.tsx` | `AuthShell`. IntentOS-branded two-column login/auth shell with dark connected-operations SVG visual. |
| `apps/dashboard/src/hooks/use-intent-os-query.ts` | `useIntentOsQuery`, `useConfirmIntentOsAction`, `useCancelIntentOsAction`, `usePaymentInvestigationQuery`, `fetchIntentOsConversations`, `fetchIntentOsConversationMessages`, `classifyIntentOsQueryError`, `validateIntentPrompt`. |

## 4. Query Lifecycle

1. Operator enters a prompt (or clicks a welcome/recovery suggestion) and selects an investigation track.
2. `validateIntentPrompt` checks non-empty, length-bounded input.
3. `useIntentOsQuery` sends `POST /api/v3/admin/intent-os/query` with `{ prompt, context_id, investigation_track }`.
4. Loading skeleton/indicator renders while pending.
5. Structured response renders based on `data.intent`:
   - `compare_top_products` → product ranking table & methodology summary
   - `investigate_orders` → `OrderIntelligenceResults`
   - `investigate_payments` → `PaymentInvestigationResults`
   - `execute_workflow` → `WorkflowResults`
   - `action_preview` → `ActionPreviewCard`
   - `action_execution` → `ActionExecutionCard`
   - `clarification_required` → clickable clarification options
6. Failed queries (`422 unsupported_intent`, network/auth errors) are classified by `classifyIntentOsQueryError` and rendered via `FailedQueryCard`.
7. Subsequent prompts in the active conversation send the persisted `context_id` for follow-up resolution.

## 5. Conversation Management

- **Context IDs & History**: Successful backend turns return `context.context_id`, `turn_count`, and `expires_at`.
- **Lazy Loading & Pagination**: `fetchIntentOsConversations` loads conversation summaries when the History drawer is opened; `fetchIntentOsConversationMessages` loads messages with `before_sequence` cursor pagination (`Load older messages`).
- **Session vs. Persistent State**: Successful queries and clarifications are persisted in SQLite on the backend. Failed queries (which do not persist a backend turn) are retained in client-side session state (`mergePersistedAndFailedMessages` / `replaceRetriedFailedPair`) so users see their failed prompt and suggestions in context during the active session.

## 6. Authentication and API Integration

In `apps/dashboard/vite.config.ts`, the dev server proxies:
- `/api/v3/admin/intent-os` → `http://localhost:4000/api/intent-os` (injecting `X-IntentOS-Auth-Mode: user_jwt`)
- `/api` and `/rails` → `VITE_API_PROXY_TARGET` (default `http://localhost:3000`)

The dashboard's `use-intent-os-query.ts` reads the current Spree admin token and store ID from `@spree/dashboard-core` (`adminClient`) and sends `Authorization: Bearer <jwt>` and `X-Spree-Store-Id: <storeId>` on IntentOS requests.

## 7. UI Design Principles

- **Additive surface**: Existing Spree dashboard navigation and resource pages remain available alongside IntentOS.
- **Answer-first layout**: Primary business answers, totals, and prioritized items appear before supporting methodology and technical step details.
- **Responsive & accessible**: Uses semantic landmarks, `aria-label` / `aria-expanded` / `role="alert"` attributes, keyboard submission, and responsive grids.
- **Customer-facing IntentOS branding**: Customer-visible login, favicon, page title, and welcome views present IntentOS identity.

## 8. Frontend Testing

Frontend unit and component tests use **Vitest** (`npm --prefix apps/dashboard test`):
- `src/pages/intent-os.test.tsx`
- `src/pages/intent-os-payments.test.tsx`
- `src/hooks/use-intent-os-query.retry.test.ts`
- `src/components/intent-os/failed-query-card.test.tsx`
- `src/components/intent-os/workflow-results.test.tsx`
- `src/components/intent-os/action-preview-card.test.tsx`

Playwright E2E configuration exists at `apps/dashboard/playwright.config.ts` (`npm --prefix apps/dashboard run test:e2e`).
