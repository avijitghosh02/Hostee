# Hostee — Multi-Tenant Hotel Management System (HMS)

**Hostee** is a cloud-first, multi-tenant Hospitality Property Management System (PMS) & CRM platform designed to manage hotel tenants, room inventory, reservations, guest profiles, housekeeping dispatch, billing, and operational analytics.

> **Status:** Early-stage prototype transitioning to a production-grade **Go-first microservices platform** under a structured **90-Day MVP Transformation Plan**.  
> See [ARCHITECTURE.md](./ARCHITECTURE.md) for deep technical specifications and [Hostee — Enterprise Architecture & 90-Day MVP Transformation Plan.pdf](./Hostee%20%E2%80%94%20Enterprise%20Architecture%20%26%2090-Day%20MVP%20Transformation%20Plan.pdf) for the full audit & execution roadmap.

---

## 1. Current State vs. Target State

### Current State (Repository Baseline)
An enterprise architecture audit of the existing codebase (`HosteeFrontend` + `HosteeBackend`) identified the following baseline:
- **Frontend (`HosteeFrontend`):** Angular `21.2.14` standalone SPA with Signals-based stores, PrimeNG `21.1.8`, TailwindCSS `4.3.0`, and Chart.js `4.5.1`. Only `SuperAdminComponent` communicates with the backend (`/api/tenants`); all 10 operational hotel modules (`Dashboard`, `Rooms`, `Reservations`, `Guests`, `Housekeeping`, `Billing`, `Reports`, `Settings`, `Website Builder`, `AI Assistant`) operate on **in-memory mock data**.
- **Backend (`HosteeBackend`):** Express `5.2.1` + TypeScript + Prisma `6` + PostgreSQL `16` (`docker-compose.yml`). Currently implements only `POST /api/auth/register` and `/api/tenants` CRUD.
- **Material Audit Gaps:**
  - **P0 Security:** `/api/tenants` has no authentication or authorization; `POST /api/auth/register` accepts arbitrary `role` (including `SUPER_ADMIN`); `JWT_SECRET` falls back to `"fallback_secret"`; frontend `AuthService` uses hardcoded plaintext mock credentials and `/superadmin` is exposed via a duplicate unauthenticated route in `app.routes.ts`.
  - **P0 Schema Drift:** `HosteeBackend/prisma/schema.prisma` defines `Tenant.tenant_login_id`, which is absent from `prisma/migrations/`.
  - **P1 Reliability & Quality:** `HosteeFrontend` fails `2/2` unit tests (`NG0201: MessageService`), `HosteeBackend` has zero tests, `ReservationsComponent.confirmBooking()` calls `inject()` outside an injection context (`NG0203`), `angular.json` lacks production `fileReplacements`, and `generateTenantLoginId` uses an unbounded `while (true)` loop.

### Target State (90-Day MVP)
Transform Hostee into a **cloud-first, containerized microservices platform** with **~90% of core PMS functionality live in production within 90 days**, preserving existing business rules while eliminating security, persistence, reliability, and observability gaps:
- **Primary Backend:** Independently buildable, testable, and deployable **Go** microservices (`api-gateway`, `auth-service`, `tenant-service`, `pms-core-service`).
- **Secondary Backend (Targeted):** **Node.js + Express** (`doc-ai-service`) used strictly where JS/TS provides concrete leverage (PDF report/invoice rendering, Stripe SDK webhooks, and future AI/Website Builder orchestration).
- **Data & State:** **PostgreSQL 16** (logical schema-per-service isolation for MVP) and **Redis 7** (rate limiting, JWT revocation/session cache, short-TTL dashboard metrics cache).

---

## 2. Target Architecture Overview

```text
Users / Hotel Staff / Super Admins
               │
               ▼
   Angular 21 SPA (Nginx Container / CDN)
               │  HTTPS (JSON + JWT)
               ▼
   API Gateway (Go) ◄──► Redis (Rate Limiting, JWT Blocklist)
     ├── /api/v1/auth/*         ──► auth-service (Go)       ──► PostgreSQL [auth schema]
     ├── /api/v1/tenants/*      ──► tenant-service (Go)     ──► PostgreSQL [tenant schema]
     ├── /api/v1/rooms|guests|
     │   reservations|hk|dash/* ──► pms-core-service (Go)   ──► PostgreSQL [pms schema]
     └── /api/v1/reports|billing|
         ai|builder/*           ──► doc-ai-service (Node)   ──► Stripe / LLM APIs
```

---

## 3. Technology Stack

| Layer | Current | Target (90-Day MVP) |
|---|---|---|
| **Frontend** | Angular `21.2.14`, PrimeNG `21.1.8`, TailwindCSS `4.3.0`, Chart.js `4.5.1` | Angular `21+` (`OnPush`, Signals, `@defer`, Vitest, Playwright) |
| **API Gateway** | None | **Go** (`net/http` + `httputil.ReverseProxy`, Redis rate limiter, JWT verifier) |
| **Primary Services** | Node.js / Express `5.2.1` (partial) | **Go 1.23+** (`chi`, `pgx/v5`, `sqlc`, `golang-migrate`) |
| **Secondary Service** | Express `5.2.1` | **Node.js 24 LTS + Express 5 + TypeScript** (PDF exports, Stripe webhooks, AI/Builder) |
| **Database** | PostgreSQL `16-alpine` (Prisma 6) | **PostgreSQL 16** (schema-per-service: `auth`, `tenant`, `pms`, `billing`) |
| **Cache / Rate Limit** | None | **Redis 7** (sliding-window rate limits, JWT revocation, KPI caching) |
| **Containers** | Postgres-only `docker-compose.yml` | Multi-stage **Dockerfiles** + full-stack `docker-compose.yml` |
| **CI/CD** | None | **GitHub Actions** (lint, unit/integration tests, Trivy/gosec, GHCR push) |
| **Observability** | `console.log` / Prisma stdout | Structured JSON logs (`slog`/`pino`), Prometheus metrics, OpenTelemetry traces |
| **Cloud Target** | Local only | Managed Containers (Cloud Run / AWS ECS Fargate) → **Kubernetes (GKE/EKS)** post-MVP |

---

## 4. Repository Structure

### Current Repository Layout
```text
Hostee/
├── HosteeBackend/          # Existing Express + Prisma + PostgreSQL prototype
│   ├── prisma/             # schema.prisma & SQL migrations (drifted)
│   ├── scratch/            # Manual fetch scripts
│   ├── src/                # auth & tenant routes/controllers
│   └── docker-compose.yml  # Local Postgres 16 container (port 5433)
└── HosteeFrontend/         # Existing Angular 21 SPA
    └── src/app/            # core/, features/, shared/
```

### Target Repository Layout (Incremental Evolution)
```text
Hostee/
├── README.md
├── ARCHITECTURE.md
├── docker-compose.yml              # Full local stack: gateway, services, frontend, postgres, redis
├── deploy/
│   ├── docker/                     # Shared/reverse-proxy configs
│   └── k8s/                        # Post-MVP Helm/Kustomize manifests
├── docs/                           # OpenAPI specs, ADRs, runbooks
├── pkg/                            # Shared Go packages (telemetry, authjwt, httputil, config)
├── services/
│   ├── api-gateway/                # Go API Gateway (routing, auth check, rate limit, CORS)
│   ├── auth-service/               # Go Auth & RBAC service
│   ├── tenant-service/             # Go Multi-tenant lifecycle service
│   ├── pms-core-service/           # Go Rooms, Guests, Reservations, Housekeeping, KPIs
│   └── doc-ai-service/             # Node.js/Express (Reports PDF, Billing/Stripe, AI/Builder)
├── HosteeFrontend/                 # Existing Angular 21 SPA (evolved in place)
└── HosteeBackend/                  # Legacy Express service (retired once strangler migration finishes)
```

---

## 5. Microservices Overview

| Service | Language | Owned Domain | MVP Status |
|---|---|---|---|
| `api-gateway` | **Go** | Edge routing, JWT verification, Redis rate limiting, CORS, `X-Request-Id` | **Must-have for MVP** |
| `auth-service` | **Go** | Login, logout, token refresh, password hashing, RBAC (`SUPER_ADMIN`..`CLEANER`) | **Must-have for MVP** |
| `tenant-service` | **Go** | Tenant CRUD, `tenant_login_id`, slugs, custom domains, subscription tiers | **Must-have for MVP** |
| `pms-core-service` | **Go** | Rooms, Guests, Reservations (ACID booking/check-in/out), Housekeeping, Dashboard KPIs | **Must-have for MVP** |
| `doc-ai-service` | **Node.js + Express** | Consolidated PDF report export, Stripe billing webhooks; AI Assistant & Website Builder | **Reports/Billing late MVP; AI & Builder post-MVP** |
| `notification-worker` | **Go** | Async email/SMS dispatch & WebSocket room-status broadcast | **Post-MVP (Can come later)** |

> **Why `pms-core-service` stays unified for MVP:** Room assignment, reservation double-booking prevention, check-in/out, and housekeeping dirty-room creation require **ACID PostgreSQL transactions**. Keeping them in one cohesive Go service prevents distributed-transaction complexity during the 90-day MVP.

---

## 6. Local Development Setup

### Prerequisites
- **Docker & Docker Compose v2**
- **Go `1.23+`** (for backend services)
- **Node.js `24+` & npm `11+`** (for `HosteeFrontend` and `doc-ai-service`)

### Running the Current Prototype Today
```bash
# 1. Start PostgreSQL (exposes port 5433 on host)
cd HosteeBackend
docker compose up -d

# 2. Configure environment (create .env with DATABASE_URL, JWT_SECRET, PORT=5000)
# Note: prisma/migrations currently lacks tenant_login_id; use `npx prisma db push` for local dev only
npm install
npm run dev

# 3. Start Angular Frontend
cd ../HosteeFrontend
npm install
npm start
# Open http://localhost:4200
```

### Target Docker Compose Local Workflow (Phase 2+)
```bash
# From repository root:
cp .env.example .env
docker compose up --build
```
`docker-compose.yml` starts PostgreSQL 16, Redis 7, `api-gateway`, `auth-service`, `tenant-service`, `pms-core-service`, `doc-ai-service`, and `HosteeFrontend` with hot-reload/healthchecks.

---

## 7. Environment & Configuration Strategy

- **Zero Secrets in Git:** Never commit `.env` files or fallback secrets (`"fallback_secret"` is eliminated). Provide `.env.example` templates with placeholder values only.
- **Fail-Fast Validation:** Every Go and Node.js service validates required env vars (`DATABASE_URL`, `REDIS_URL`, `JWT_PUBLIC_KEY` / `JWT_SECRET`, `PORT`, `ALLOWED_ORIGINS`) at startup and exits non-zero if invalid.
- **Environment Separation:**
  - *Local:* `.env` loaded by `docker-compose.yml`.
  - *Cloud:* Environment variables injected via Cloud Secret Manager (GCP Secret Manager / AWS Secrets Manager) or Kubernetes Secrets/External Secrets Operator.
- **Frontend Build Config:** Configure `angular.json` `fileReplacements` so production builds inject the gateway URL rather than `http://localhost:5000/api`.

---

## 8. Database & Redis Strategy

### PostgreSQL Strategy (Logical Schema-per-Service)
- **MVP Decision:** Run one managed **PostgreSQL 16** cluster with **isolated schemas per service** (`auth`, `tenant`, `pms`, `billing`) and **dedicated database roles/credentials per service**.
- **Strict Ownership Rule:** Cross-schema SQL `JOIN`s and cross-schema foreign keys are forbidden. Services exchange IDs (`tenant_id`, `user_id`) and query via APIs or propagated JWT context. This eliminates distributed transactions during the MVP while making physical database splitting a configuration change later.
- **Migrations:** Each Go service owns versioned SQL migrations (`golang-migrate`) run as a pre-deploy job or startup init step. First remediation step: reconcile the existing `tenant_login_id` schema drift.

### Redis 7 Strategy
1. **Rate Limiting:** Sliding-window / token-bucket counters at `api-gateway` (per-IP on `/auth/login`, per-`tenant_id` on operational APIs).
2. **Auth State:** Short-lived refresh token allowlist and revoked-JTI blocklist for immediate logout/tenant suspension enforcement.
3. **Read Caching:** Short-TTL (`30s–60s`) cache for computed Dashboard KPIs (`occupancyRate`, `adr`, `revPar`) invalidated on check-in/out/rate mutation.

---

## 9. API & Service Communication

- **External API:** Versioned REST/JSON (`/api/v1/...`) through `api-gateway` with standardized envelopes (`{ success, message, data, meta, requestId }`).
- **Gateway Propagation:** After verifying JWT and rate limits, `api-gateway` forwards requests over the private Docker/VPC network and injects trusted headers (`X-Request-Id`, `X-Tenant-ID`, `X-User-ID`, `X-User-Role`), stripping any client-supplied versions of those headers.
- **Resilience:** Strict downstream HTTP timeouts (`5s` default, `15s` export), idempotency keys (`Idempotency-Key`) on booking/payment POSTs, and bounded retries only on idempotent `GET` calls.

---

## 10. Authentication & Authorization

- **Authentication:** `POST /api/v1/auth/login` verifies `tenant_login_id` + `email` + `password` (`bcrypt`/`argon2id`) via `auth-service` + `tenant-service`, returning an **HttpOnly, Secure, SameSite=Lax** cookie (or short-lived 15m Access JWT + 7d rotating Refresh Token).
- **Authorization (RBAC + Tenant Isolation):**
  - Standardized Roles: `SUPER_ADMIN`, `HOTEL_ADMIN`, `MANAGER`, `RECEPTIONIST`, `CLEANER`.
  - `SUPER_ADMIN` (`tenantId = null`) manages platform tenants (`/api/v1/tenants`).
  - All hotel staff requests are strictly scoped to `claims.tenantId`; cross-tenant ID access returns `403 Forbidden` or `404 Not Found`.
  - Public `/api/auth/register` self-role selection is **removed**; staff creation is restricted to `HOTEL_ADMIN` / `SUPER_ADMIN`.

---

## 11. Testing Strategy

- **Go Services:** Unit tests (`go test -race ./...`) for domain rules (booking date math, overlap detection, `tenant_login_id` generation) + integration tests with `testcontainers-go` against real PostgreSQL/Redis.
- **Node.js Service:** Vitest + Supertest tests for PDF/Stripe webhook signature validation.
- **Frontend (`HosteeFrontend`):** Fix `app.spec.ts` (`MessageService` provider), test guards, interceptors, and Signal stores via Vitest.
- **Contract & E2E:** OpenAPI schema validation in CI + Playwright E2E tests for critical flows (Login → Tenant Provisioning → Room Creation → Reservation Check-in/Check-out → Housekeeping Sync).

---

## 12. Observability

- **Structured Logging:** JSON logs (`slog` in Go, `pino` in Node) emitting `timestamp`, `level`, `service`, `requestId`, `tenantId`, `userId`, `latencyMs`, `status`. PII and passwords/tokens are never logged.
- **Metrics:** Prometheus `/metrics` endpoint per service tracking Golden Signals (RPS, 4xx/5xx error rate, p50/p95/p99 latency, DB pool saturation).
- **Tracing:** OpenTelemetry trace context (`traceparent`) + `X-Request-Id` propagated from Angular → Gateway → Services → SQL.
- **Health Checks:** `/healthz` (process liveness) and `/readyz` (PostgreSQL `SELECT 1` + Redis `PING` readiness).

---

## 13. CI/CD & Production Cloud Direction

- **CI Pipeline (GitHub Actions):** On every PR: `go test -race`, `golangci-lint`, `ng test`, `tsc --noEmit`, OpenAPI check, `gosec` / `npm audit` / Trivy container scan.
- **CD Pipeline:** Build immutable multi-stage Docker images tagged by Git SHA → push to GHCR/ECR/Artifact Registry → run DB migrations → rolling deploy to staging → smoke test → manual/automated promote to production.
- **Cloud Path:**
  - **MVP (Days 1–90):** Managed containers (**Google Cloud Run** or **AWS ECS Fargate**) + Managed **PostgreSQL** (Cloud SQL / RDS) + Managed **Redis** (Memorystore / ElastiCache) + CDN/object storage for `HosteeFrontend`. Zero Kubernetes control-plane overhead during the 90-day sprint.
  - **Post-MVP (Months 4–6):** Migrate the exact same OCI containers to **Kubernetes (GKE/EKS)** with Helm charts, HPA autoscaling, and NetworkPolicies when team/traffic scale justifies it.

---

## 14. 90-Day Transformation Roadmap

| Phase | Timeline | Core Deliverables |
|---|---|---|
| **Phase 1 — Foundation** | Weeks 1–2 | Fix `tenant_login_id` migration, remove `/superadmin` bypass & `NG0203` crash, fix `app.spec.ts`, add CI skeleton, `.env.example`, and `angular.json` prod config |
| **Phase 2 — Core Infrastructure** | Weeks 3–4 | Full-stack `docker-compose.yml`, PostgreSQL schema layout, Redis 7, Go `api-gateway` (rate limit + request IDs + structured logs), shared Go `pkg/` telemetry/auth |
| **Phase 3 — Core Microservices** | Weeks 5–8 | Go `auth-service` (`login`/`me`/`refresh`/RBAC), Go `tenant-service` (protected CRUD), Go `pms-core-service` (Rooms, Guests, Reservations, Housekeeping, KPIs) |
| **Phase 4 — Feature Migration** | Weeks 9–10 | Wire `HosteeFrontend` stores/auth to real Go APIs (retiring mock stores & legacy `HosteeBackend`), fix broken search/dropdown/table bindings, build `doc-ai-service` reports/billing MVP |
| **Phase 5 — Hardening** | Weeks 11–12 | E2E Playwright suite, load testing, automated DB backups/restore drill, Prometheus/alerting dashboards, security pentest checklist, production cloud rollout |

---

## 15. Important Architectural Principles

1. **Preserve Business Behavior First:** Do not alter existing PMS business rules while extracting into Go/Node services; capture current rules in tests before refactoring.
2. **Isolate Tenants by Default:** Every PMS query and cache key must be scoped by verified `tenant_id` from JWT context—never trust client-sent `tenantId` in request bodies.
3. **Pragmatic Service Boundaries:** Avoid nano-services. Keep transactional PMS entities (`Rooms`, `Reservations`, `Guests`, `Housekeeping`) together in `pms-core-service` for ACID safety.
4. **Everything Reproducible via Code:** Every service builds with `docker build`, tests run in CI, and schemas evolve solely through versioned SQL migrations.
