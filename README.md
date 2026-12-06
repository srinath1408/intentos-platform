# IntentOS

An Intent-Native Business Operations Platform.

> **From business intent to verified business operations.**

## Overview

IntentOS adds an intent-native operating layer to a commerce management application.

Instead of requiring operators to navigate across multiple dashboard pages, filters, and disconnected operational views, IntentOS allows users to describe business objectives in natural language.

The platform interprets the request, resolves it to registered business operations, validates permissions and business constraints, executes the appropriate application services, verifies resulting state, and presents structured, business-friendly results.

IntentOS is not simply a chatbot interface. Its core value lies in deterministic-first backend orchestration, request-scoped authorization, and controlled integration with real commerce operations.

## Problem

Commerce administrators frequently need to investigate product performance, order fulfilment, and payment outcomes across different dashboard areas. This creates repetitive navigation, fragmented context, and manual investigation.

## Solution

IntentOS provides a unified natural-language interface inside the commerce dashboard for business investigations, multi-step operational workflows, and guarded operational actions.

## Core Capabilities

### Product Intelligence
- Product performance ranking across configurable reporting periods (`today`, `last_7_days`, `month_to_date`, `last_30_days`, or explicit date windows).
- Revenue, units sold, and retail-price-based comparisons (`weighted_score`, `revenue`, `units_sold`, `price`).
- Store-timezone-aware reporting periods and human-readable cutoff timestamps.
- Plain-language ranking methodology explanations and explicit limitation disclosures.

### Order Intelligence
- Order lookup by order number or ID, and operational status filtering (including unfulfilled, awaiting shipment, paid, and canceled/refunded orders).
- Order summaries, line-item breakdowns, fulfilment status, and operational context.

### Payment Investigation
- Investigation of failed and retried payment attempts.
- Classification into recovered (`recovered`), unresolved failed (`unresolved_failed`), canceled/voided (`canceled_voided`), paid (`paid`), and pending/unpaid (`pending_or_unpaid`) outcomes.
- Sanitized card and gateway diagnostic metadata without exposing sensitive payment secrets.

### Workflow Orchestration
- Prioritized fulfilment planning (`prioritized_fulfillment_plan`) backed by a DAG workflow engine and registered operations.
- Candidate unfulfilled order filtering (`orders.filter_high_value_unfulfilled`), payment readiness checks (`payments.verify_order_readiness`), stock readiness checks (`stock.check_levels`), and deterministic prioritization (`fulfillment.prioritize_plan`).
- Explicit step-level status tracking (`completed`, `failed`, `blocked`, `skipped`, `uncertain`) and partial-result handling when optional enrichment fails or is unauthorized.

### Controlled Actions
- `fulfill_order` — Fulfil or ship an order (`orders.fulfill_shipment`).
- `capture_payment` — Capture an authorized payment (`payments.capture_payment`).
- `cancel_order` — Cancel an order without automatic refund (`orders.cancel_order`).
- `create_refund` — Create a refund for a payment (`refunds.create_refund`).

All controlled actions follow a strict lifecycle: **preview → explicit confirmation (with SHA-256 `payload_hash` verification) → revalidation → execution → post-action verification**, with reconciliation support for uncertain network outcomes.

## Architecture Principles

- **Deterministic-first intent interpretation**: Pattern-based parsing (`DeterministicIntentInterpreter`) and conversation follow-up resolution (`FollowUpResolver`) handle supported queries before any LLM fallback is considered.
- **LLM as a constrained language adapter, not business authority**: Google Gemini (`LlmIntentAdapter`) is optional and only translates unresolved natural language into typed intent schemas; it cannot execute operations or grant permissions.
- **Registered operations and typed validation**: All workflow and write steps are registered in `OperationRegistry` with Zod input/output schemas and declared permission requirements.
- **Request-scoped authentication and authorization**: User JWTs and `X-Spree-Store-Id` headers are propagated per request to the commerce API, which remains the authority on identity, store membership, and RBAC.
- **Existing commerce services remain the source of truth**: Commerce entities live in PostgreSQL managed by the Rails/Spree server; IntentOS does not duplicate commerce records.
- **Explicit confirmation for consequential writes**: State-changing operations require a persisted preview, user confirmation, and matching `payload_hash`.
- **Post-action verification**: Writes re-query the commerce API to verify resulting state and record `before_state` and `after_state`.
- **Clear handling of partial results and uncertainty**: Independent workflow steps are preserved if optional dependencies fail, and uncertain write outcomes are never blindly retried.

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 8, TanStack Router, TanStack Query, React Hook Form, i18next, Tailwind CSS |
| **Backend** | Node.js (built-in `node:sqlite`), Express 4, TypeScript 5, Zod 3, `dotenv` |
| **Commerce Integration** | Spree Commerce Rails 8.1 server (`server/`), Spree Admin API v3, `@spree/admin-sdk`, `@spree/dashboard`, `@spree/dashboard-core`, `@spree/dashboard-ui` |
| **Databases** | PostgreSQL 18 (commerce records owned by Spree Rails server), SQLite (`intentos-conversations.sqlite` for IntentOS conversations, messages, and controlled-action state) |
| **AI Integration** | Google Gemini API (optional constrained intent adapter via `GEMINI_API_KEY`, default model `gemini-3.5-flash-lite`) |
| **Testing & Dev Infrastructure** | Vitest, Supertest, Playwright (configured in `apps/dashboard`), Docker Compose (`docker-compose.dev.yml`), `@spree/cli` |

## Repository Structure

```text
intentos-platform/
├── apps/
│   └── dashboard/              # React + Vite dashboard application with IntentOS workspace
├── docs/                       # Technical documentation
│   ├── api/                    # HTTP API reference
│   ├── architecture/           # System architecture and diagrams
│   ├── backend/                # Express backend module architecture
│   ├── database/               # Data ownership, SQLite schema, and workflow/action state
│   └── frontend/               # Dashboard UI, hooks, and component architecture
├── intentos-backend/           # Node.js + Express + TypeScript IntentOS orchestration API
├── scripts/                    # Helper scripts (e.g., live integration smoke script)
├── server/                     # Spree Commerce Rails 8.1 API server & PostgreSQL migrations
├── docker-compose.dev.yml      # Local development Docker Compose stack (Rails, Postgres, Mailpit)
├── docker-compose.yml          # Production Compose definition (do not use for local dev)
├── package.json                # Root workspace scripts (@spree/cli wrappers)
├── README.md                   # Project overview and setup guide
└── THIRD_PARTY_NOTICES.md      # Third-party license attributions
```

## Local Development Setup

### Prerequisites
- **Node.js**: Node.js 22+ is required (the backend uses built-in `node:sqlite`, and `@types/node` targets `^22.10.0`).
- **Docker Desktop / Docker Compose**: Required to run the Spree Rails API (`server/`) and PostgreSQL (`postgres:18-alpine`) via `docker-compose.dev.yml`.

### 1. Start the Commerce Backend (Development Compose)

Always use the development Compose configuration (`npm run dev` / `spree dev`, or `docker-compose.dev.yml` explicitly). Do **not** use `docker-compose.yml` for local development.

```bash
# Install root CLI dependencies
npm install

# Start Rails + PostgreSQL + Mailpit in development mode
docker compose -f docker-compose.dev.yml up -d
# Or use the Spree CLI wrapper:
npm run dev
```

The Spree Rails API runs on `http://localhost:3000`.

### 2. Configure and Start `intentos-backend`

```bash
cd intentos-backend
npm install
cp .env.example .env
```

Edit `intentos-backend/.env` with your local values:
- `PORT=4000`
- `INTENTOS_API_TOKEN` — shared service bearer token (required by `loadConfig`)
- `SPREE_API_URL=http://localhost:3000`
- `SPREE_API_KEY` or `SPREE_ADMIN_TOKEN` — fallback/service Spree credential
- `GEMINI_API_KEY` — optional Google Gemini API key for LLM fallback (deterministic interpretation works without it)

Start the backend in watch mode:

```bash
npm run dev
```

The IntentOS backend listens on `http://localhost:4000` (health check at `GET /health`).

### 3. Configure and Start `apps/dashboard`

```bash
cd apps/dashboard
npm install
cp .env.example .env.local
```

Ensure `apps/dashboard/.env.local` sets:

```env
VITE_API_PROXY_TARGET=http://localhost:3000
```

Start the Vite dev server:

```bash
npm run dev
```

In development, Vite proxies `/api/v3/admin/intent-os/*` to `http://localhost:4000/api/intent-os/*` (injecting `X-IntentOS-Auth-Mode: user_jwt`) and proxies `/api/*` and `/rails/*` to `VITE_API_PROXY_TARGET` (`http://localhost:3000`).

## Testing

Run each suite independently from its package directory (or with `--prefix`):

```bash
# Backend unit and API integration tests (Vitest + Supertest)
npm --prefix intentos-backend test

# Dashboard unit/component tests (Vitest)
npm --prefix apps/dashboard test

# Backend TypeScript build
npm --prefix intentos-backend run build

# Dashboard production Vite build
npm --prefix apps/dashboard run build

# TypeScript typecheck
npm --prefix intentos-backend run typecheck
npm --prefix apps/dashboard run typecheck
```

## Security

- **Request-scoped User JWT mode (`user_jwt`)**: Browser requests pass the user's Bearer JWT and `X-Spree-Store-Id` header. IntentOS rejects service tokens in `user_jwt` mode and forwards the user's JWT directly to Spree Admin API `/api/v3/admin/me` and `/api/v3/admin/store` to verify identity and store access.
- **Service mode (`service`)**: Restricted to server-to-server read operations using `INTENTOS_API_TOKEN`. Controlled-action previews, confirmations, cancellations, reconciliations, and conversation persistence require a verified `user_jwt` principal.
- **Confirmation safeguards**: Controlled actions persist a canonical SHA-256 `payload_hash` and expire after 10 minutes (`DEFAULT_ACTION_TTL_MS`). Confirmation requires exact `payload_hash` matching and owner (`store_id`, `verified_user_id`) verification.
- **Secret management**: `.env`, `.env.local`, `.spree/`, and SQLite database files are excluded from Git. Never commit real API keys, JWTs, or database credentials.

## Third-Party Attribution

See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for license notices covering direct dependencies, upstream Spree packages, icons, and bundled fonts.

## Documentation Index

- [System Architecture](./docs/architecture/SYSTEM_ARCHITECTURE.md)
- [Backend Architecture](./docs/backend/BACKEND_ARCHITECTURE.md)
- [Frontend Architecture](./docs/frontend/FRONTEND_ARCHITECTURE.md)
- [Database, Persistence and Workflow Design](./docs/database/DATABASE_AND_WORKFLOW.md)
- [IntentOS API Reference](./docs/api/API_DOCUMENTATION.md)
