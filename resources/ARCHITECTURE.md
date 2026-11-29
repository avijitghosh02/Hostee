# Hostee — Enterprise Target Architecture Specification

**Document Role:** Official Technical Architecture Blueprint  
**Baseline:** Derived from the comprehensive repository audit of `G:\Hostee` (`HosteeFrontend` Angular 21 + `HosteeBackend` Express/Prisma/PostgreSQL)  
**Target Horizon:** 90-Day Production MVP (Cloud-First Go Microservices + Targeted Node.js/Express)

---

## 1. Architectural Context & Mandate

### 1.1 Current-State Baseline Constraints
The repository audit established that Hostee currently consists of:
- `HosteeFrontend` (`Angular 21.2.14`, `PrimeNG 21.1.8`, `TailwindCSS 4.3.0`): 11 feature areas where **10 use in-memory mock Signal stores** (`src/app/core/store/*.ts`) and hardcoded demo credentials (`src/app/core/auth/auth.service.ts`), while `SuperAdminComponent` (`964` lines) directly calls `/api/tenants`.
- `HosteeBackend` (`Express 5.2.1`, `Prisma 6`, `PostgreSQL 16`): Implements only `POST /api/auth/register` and unauthenticated `/api/tenants` CRUD, with schema-migration drift (`Tenant.tenant_login_id` missing from SQL migrations), zero automated tests, and zero observability.

### 1.2 Architectural Principles
1. **Go-First Backend:** All high-concurrency core platform, gateway, auth, multi-tenancy, and transactional PMS services are implemented in **Go** (`1.23+`).
2. **Node.js + Express Strictly by Exception:** Retained only for `doc-ai-service` where TypeScript/Node provides clear ecosystem advantages (HTML/PDF report rendering, Stripe Node SDK webhook verification, and post-MVP AI/Website Builder orchestration).
3. **No Premature Business-Logic Rewrites:** Existing PMS semantics (room statuses, housekeeping workflow, reservation states, tariff calculation, tenant login ID format) are preserved behind clean service boundaries and covered by tests before any domain refactoring.
4. **Cohesive Bounded Contexts over Nano-Services:** Avoid splitting ACID-coupled hospitality operations (booking + room allocation + check-in/out + housekeeping state) across multiple services during the 90-day MVP.
5. **Cloud-First & Container-Native:** Every service is an independently buildable, testable, stateless OCI container orchestrated locally via `docker-compose.yml`, deployable to managed containers (Cloud Run / ECS Fargate) for MVP, and directly portable to Kubernetes (`GKE`/`EKS`) post-MVP.

---

## 2. System Architecture

### 2.1 High-Level Topology

```text
+------------------------------------------------------------------------------+
|                              CLIENT TIER                                     |
|  Hotel Staff (Admin, Manager, Receptionist, Cleaner) & Platform Super Admin  |
+--------------------------------------+---------------------------------------+
                                       │ HTTPS / TLS 1.3
                                       ▼
+------------------------------------------------------------------------------+
|                      CDN / CLOUD LOAD BALANCER (L7)                          |
|   Static Angular 21 SPA Assets  │  /api/* Reverse Proxy to API Gateway       |
+---------------------------------+--------------------------------------------+
                                  │
                                  ▼
+------------------------------------------------------------------------------+
|                         API GATEWAY (Go Service)                             |
|  - TLS Termination (upstream) / Security Headers / Strict CORS Allowlist     |
|  - Correlation ID Injection (X-Request-Id) & OpenTelemetry Span Root         |
|  - JWT Signature Verification + Redis JTI Revocation Check                   |
|  - Redis Distributed Rate Limiting (Per-IP & Per-Tenant)                     |
|  - Trusted Header Injection: X-Tenant-ID, X-User-ID, X-User-Role             |
+-------+-------------------+-------------------+-------------------+----------+
        │ HTTP/JSON         │ HTTP/JSON         │ HTTP/JSON         │ HTTP/JSON
        ▼                   ▼                   ▼                   ▼
+---------------+   +---------------+   +---------------+   +------------------+
| auth-service  |   |tenant-service |   |pms-core-svc   |   | doc-ai-service   |
|     (Go)      |   |     (Go)      |   |     (Go)      |   | (Node/Express)   |
|               |   |               |   |               |   |                  |
| - Login/Me    |   | - Tenant CRUD |   | - Rooms       |   | - PDF Reports    |
| - Refresh/Out |   | - LoginID Gen |   | - Guests      |   | - Billing/Stripe |
| - RBAC/Users  |   | - Tiers/Status|   | - Reservations|   | - AI (Post-MVP)  |
|               |   |               |   | - Housekeeping|   | - Builder (Post) |
|               |   |               |   | - Live KPIs   |   |                  |
+-------+-------+   +-------+-------+   +-------+-------+   +--------+---------+
        │                   │                   │                    │
        ▼                   ▼                   ▼                    ▼
+------------------------------------------------------------------------------+
|                        DATA & STATE PLANE                                    |
|  PostgreSQL 16 (Logical Schema-per-Service: auth | tenant | pms | billing)   |
|  Redis 7       (Rate Limits | Refresh/JTI Blocklist | KPI Cache | Streams)   |
+------------------------------------------------------------------------------+
        │
        ▼ (Async / Outbound Integrations - Post-MVP or Late MVP)
  Stripe API  │  SMTP/Email Provider  │  LLM Provider (Server-Side Proxy Only)
```

### 2.2 Synchronous vs. Asynchronous Communication
- **External Client → Gateway:** HTTPS REST/JSON (`/api/v1/*`).
- **Gateway → Microservices:** Synchronous HTTP/1.1 keep-alive (or HTTP/2) REST/JSON over private VPC/Docker network. Timeouts enforced at gateway (`5s` standard, `15s` report export).
- **Internal Service-to-Service:** Minimized by design.
  - `auth-service` queries `tenant-service` (HTTP `GET /internal/tenants/by-login-id/:id`, cached in Redis for `60s`) during login to verify `tenant_login_id` and confirm `Tenant.status == ACTIVE`.
  - `pms-core-service` trusts verified `X-Tenant-ID` / `X-User-ID` / `X-User-Role` headers injected by `api-gateway` (never accepting client-supplied tenant headers).
- **Asynchronous Messaging (Redis Streams — Deferred to Post-MVP unless needed for exports):** Used later for email notifications, audit-log archival, and WebSocket room-board push without adding Kafka/RabbitMQ operational overhead in the 90-day MVP.

---

## 3. Service Boundaries

### 3.1 `api-gateway` (Go) — *Must-Have MVP*
- **Responsibility:** Single external API ingress, path routing, JWT verification, Redis rate limiting, CORS enforcement, security headers, request ID injection, and access logging.
- **Owned Domain:** Edge traffic policy only (no business data).
- **APIs:** Proxies `/api/v1/auth/*`, `/api/v1/tenants/*`, `/api/v1/rooms/*`, `/api/v1/guests/*`, `/api/v1/reservations/*`, `/api/v1/housekeeping/*`, `/api/v1/dashboard/*`, `/api/v1/reports/*`, `/api/v1/billing/*`. Exposes `/healthz`, `/readyz`, `/metrics`.
- **Database Ownership:** None (uses Redis 7 for rate-limit buckets and JWT revocation lookups).
- **Dependencies:** Redis 7 + downstream services.
- **Communication:** Reverse proxy (`net/http/httputil`) over private internal network.
- **Scaling Considerations:** Horizontally stateless; scales on CPU/RPS. Redis connection pool shared across goroutines.
- **Security Considerations:** Strips inbound `X-Tenant-ID`, `X-User-ID`, `X-User-Role`, `X-Internal-Auth` headers from external clients before re-injecting cryptographically verified values; enforces body size caps (e.g., `1MB`).

### 3.2 `auth-service` (Go) — *Must-Have MVP*
- **Responsibility:** Authentication (`login`, `logout`, `refresh`, `me`), staff user provisioning inside a tenant, password hashing (`argon2id` / `bcrypt` compatibility for existing hashes), JWT issuance, and RBAC enforcement.
- **Owned Domain:** Identity, credentials, sessions, and `User` records (`SUPER_ADMIN`, `HOTEL_ADMIN`, `MANAGER`, `RECEPTIONIST`, `CLEANER`).
- **APIs:**
  - `POST /api/v1/auth/login` (requires `tenantLoginId` or super-admin mode + `email` + `password`)
  - `POST /api/v1/auth/logout` (revokes refresh token & JTI in Redis)
  - `POST /api/v1/auth/refresh` (rotates refresh token)
  - `GET /api/v1/auth/me` (returns authenticated user + tenant summary)
  - `POST /api/v1/users` / `GET /api/v1/users` / `PATCH /api/v1/users/:id` (authenticated `HOTEL_ADMIN` scoped to own `tenantId`, or `SUPER_ADMIN`). *Public self-role registration is eliminated.*
- **Database Ownership:** PostgreSQL `auth` schema (`users`, `refresh_tokens`, `audit_events`).
- **Dependencies:** PostgreSQL (`auth` schema), Redis 7 (token blocklist & refresh store), `tenant-service` (tenant status/login-ID lookup).
- **Communication:** REST/JSON via `api-gateway`; internal HTTP call to `tenant-service`.
- **Scaling Considerations:** Stateless; CPU-bound during password hashing (`bcrypt`/`argon2id`), so keep cost factor tuned (`bcrypt` cost `10-12`) and horizontally scalable.
- **Security Considerations:** Constant-time password verification, per-account + per-IP brute-force rate limits, zero fallback JWT secrets, asymmetric `RS256`/`EdDSA` signing (gateway validates with public key; only `auth-service` holds private key).

### 3.3 `tenant-service` (Go) — *Must-Have MVP*
- **Responsibility:** Multi-tenant hotel onboarding, lifecycle management (`ACTIVE`, `SUSPENDED`, `INACTIVE`), subscription tiers (`FREE`, `BASIC`, `PREMIUM`, `ENTERPRISE`), `slug` / `customDomain` uniqueness, and collision-safe `tenant_login_id` generation.
- **Owned Domain:** Platform Tenancy Control Plane (`Tenant`).
- **APIs:**
  - `POST /api/v1/tenants` (`SUPER_ADMIN` only; creates tenant and calls `auth-service` or issues outbox/compensating cleanup if initial admin creation fails)
  - `GET /api/v1/tenants` (`SUPER_ADMIN` only; paginated, filterable by tier/status/search)
  - `GET /api/v1/tenants/:slug` (`SUPER_ADMIN` or `HOTEL_ADMIN` matching `claims.tenantId`)
  - `PUT /api/v1/tenants/:id` (`SUPER_ADMIN` only)
  - `DELETE /api/v1/tenants/:id` (`SUPER_ADMIN` only; soft-delete `deleted_at` + tenant suspension before hard purge)
  - `GET /internal/tenants/by-login-id/:loginId` (internal-only lookup for `auth-service`)
- **Database Ownership:** PostgreSQL `tenant` schema (`tenants`).
- **Dependencies:** PostgreSQL (`tenant` schema), Redis (caches `loginId -> tenant` status), `auth-service` (for initial `HOTEL_ADMIN` provisioning during onboarding).
- **Communication:** REST/JSON.
- **Scaling Considerations:** Low write volume, moderate read volume during login (mitigated by 60s Redis cache invalidated on tenant status update).
- **Security Considerations:** Strictly `SUPER_ADMIN`-gated externally; suspending a tenant invalidates cached status immediately and triggers token revocation checks.

### 3.4 `pms-core-service` (Go) — *Must-Have MVP*
- **Responsibility:** Core hotel operations—Room inventory, Guest CRM, Reservations lifecycle (inquiry → confirmed → checked_in → checked_out / cancelled), Housekeeping task dispatch, and live Operational Dashboard KPIs (`occupancyRate`, `adr`, `revPar`, `revenue`, `checkInsToday`, `checkOutsToday`).
- **Owned Domain:** Core Hospitality PMS Operations.
- **APIs:**
  - `/api/v1/rooms` (`GET`, `POST`, `GET /:id`, `PUT /:id`, `PATCH /:id/status`, `DELETE /:id`)
  - `/api/v1/guests` (`GET`, `POST`, `GET /:id`, `PUT /:id`, `DELETE /:id`)
  - `/api/v1/reservations` (`GET`, `POST`, `GET /:id`, `PUT /:id`, `PATCH /:id/status`, `POST /:id/check-in`, `POST /:id/check-out`, `DELETE /:id`)
  - `/api/v1/housekeeping` (`GET`, `PATCH /:roomId/status`, `PATCH /:roomId/assign`)
  - `/api/v1/dashboard/metrics`, `/api/v1/dashboard/occupancy`, `/api/v1/dashboard/revenue`
- **Database Ownership:** PostgreSQL `pms` schema (`rooms`, `guests`, `reservations`, `housekeeping_tasks`).
- **Dependencies:** PostgreSQL (`pms` schema), Redis (short-TTL dashboard KPI cache).
- **Communication:** REST/JSON via `api-gateway`.
- **Scaling Considerations:** Primary operational workload. Indexed by `(tenant_id, status)`, `(tenant_id, check_in, check_out)`, and `(tenant_id, room_id)`. Supports cursor/offset pagination on all list endpoints.
- **Security Considerations:** Every SQL query enforces `WHERE tenant_id = $1` derived exclusively from verified `X-Tenant-ID`. Role enforcement per endpoint (e.g., `CLEANER` can view assigned housekeeping tasks and update cleanliness status, but cannot delete rooms or export financial ledgers).

### 3.5 `doc-ai-service` (Node.js + Express + TypeScript) — *Targeted Secondary Service*
- **Responsibility:** Capabilities where Node.js + TypeScript provides clear ecosystem leverage:
  1. **MVP Late-Phase:** Consolidated financial/audit PDF report generation (`/api/v1/reports/export`, `/api/v1/reports/revenue`, `/api/v1/reports/occupancy`) and Stripe payment/webhook integration (`/api/v1/billing/*`).
  2. **Post-MVP:** Server-side LLM proxy for Notion AI Assistant (`/api/v1/ai/*`) and Direct Website Builder publishing (`/api/v1/website-builder/*`).
- **Owned Domain:** Billing Invoices/Payment Intents, Report Exports, Website Configurations.
- **Database Ownership:** PostgreSQL `billing` schema (`subscriptions`, `invoices`, `website_configs`).
- **Dependencies:** PostgreSQL (`billing` schema), `pms-core-service` (read-only internal REST queries for report aggregation), Stripe API, LLM API (post-MVP).
- **Communication:** REST/JSON via `api-gateway`; verifies Stripe webhook HMAC signatures directly.
- **Scaling Considerations:** Memory-isolated container for PDF generation so heavy rendering never impacts Go core PMS latency.
- **Security Considerations:** Never exposes Stripe secret keys or LLM keys to `HosteeFrontend`; validates `Idempotency-Key` on payment endpoints and webhook signatures on `/webhooks/stripe`.

### 3.6 `notification-worker` (Go) — *Post-MVP (Deferred)*
- **Responsibility:** Consumes Redis Streams events (`reservation.confirmed`, `housekeeping.assigned`, `tenant.created`) to send emails/SMS and push real-time WebSocket updates to reception desks.
- **MVP Status:** Deferred until post-MVP; MVP uses synchronous API responses and explicit UI refresh/polling.

---

## 4. Data Architecture

### 4.1 Database-per-Service vs. Shared Database Decision

| Option | Assessment for 90-Day MVP | Decision |
|---|---|---|
| **Full Physical DB per Service** | Requires 4+ Postgres instances, 4 backup schedules, higher cloud cost, and extra Terraform/DevOps overhead within 90 days. | Rejected for MVP; target for high-scale Phase 2+ if needed. |
| **Shared Unstructured DB** | Leads to cross-domain SQL joins and tight coupling (distributed monolith). | **Rejected.** |
| **Logical Schema-per-Service on Shared Postgres 16** | Single managed Postgres instance (one backup/HA setup), but **strict logical isolation**: separate schemas (`auth`, `tenant`, `pms`, `billing`) and separate DB users with permissions restricted to their own schema. Zero cross-schema joins or FKs. | **SELECTED FOR MVP.** |

### 4.2 Schema Ownership & Existing Drift Remediation
1. **Immediate Migration Fix:** Before migrating `tenant-service` to Go, resolve the current Prisma migration drift where `Tenant.tenant_login_id` exists in `HosteeBackend/prisma/schema.prisma:44` without a corresponding SQL file in `prisma/migrations/`.
2. **Migration Ownership:** Each Go service maintains its own `migrations/` directory using `golang-migrate` with schema-scoped migration history tables (`schema_migrations_auth`, `schema_migrations_tenant`, `schema_migrations_pms`).
3. **Key Schema Improvements Over Current Prototype:**
   - Replace `User.email @unique` global constraint review: keep global email uniqueness for super-admin/login ergonomics or pair `(tenant_login_id, email)` uniqueness for multi-hotel staff, indexed with `(tenant_id, role)` and `(tenant_id, is_active)`.
   - Add **PostgreSQL `btree_gist` exclusion constraint** (or `SERIALIZABLE`/`SELECT FOR UPDATE` lock) on `pms.reservations` (`room_id`, `daterange(check_in, check_out, '[)')`) for active statuses (`confirmed`, `checked_in`) to prevent double-booking at the database level.
   - Replace `Tenant` cascade hard-delete (`onDelete: Cascade`) with **soft-delete (`deleted_at`) + `SUSPENDED` state** so accidental deletion cannot permanently wipe a hotel's financial/booking history.

### 4.3 Redis 7 Architecture
- **Key Namespacing:**
  - `rl:ip:{ip}:{route}` — Sliding-window rate limit counter (`TTL 60s`).
  - `rl:tenant:{tenantId}:{route}` — Tenant API quota counter (`TTL 60s`).
  - `auth:revoked:{jti}` — Revoked JWT ID (`TTL = remaining token lifetime`).
  - `auth:refresh:{tokenHash}` — Active refresh token family for rotation & reuse detection.
  - `tenant:login:{loginId}` — Cached tenant `{ id, status, tier }` (`TTL 60s`, explicitly evicted on `PUT/DELETE /tenants`).
  - `pms:kpi:{tenantId}:{date}` — Cached dashboard KPIs (`TTL 30s`, invalidated on reservation/room/housekeeping mutations).
- **Failure Policy:** Rate limiter **fails open with warning logs** (or falls back to in-memory per-instance limiter) if Redis experiences transient unavailability, whereas `auth:revoked` check fails closed on high-risk admin endpoints.

### 4.4 Transaction Boundaries & Consistency
- **Inside `pms-core-service` (Strong ACID Consistency):**
  - *Booking Confirmation:* Single DB transaction checks room availability (`FOR UPDATE`), inserts `reservation`, updates `room.status = 'reserved'`.
  - *Check-In:* Single DB transaction sets `reservation.status = 'checked_in'`, updates `room.status = 'occupied'`, invalidates `pms:kpi:{tenantId}` cache.
  - *Check-Out:* Single DB transaction sets `reservation.status = 'checked_out'`, updates `room.status = 'vacant'`, `room.housekeeping = 'dirty'`, and creates/updates `housekeeping_tasks` (`status = 'dirty'`), resolving the current audit finding where `RoomsStore` and `HousekeepingStore` fall out of sync.
- **Cross-Service (`tenant-service` + `auth-service` Onboarding):**
  - `tenant-service` creates the `Tenant` record (`status = 'PROVISIONING'` or `'ACTIVE'`), calls `auth-service` internal endpoint with an `Idempotency-Key` to create the initial `HOTEL_ADMIN`. If `auth-service` fails, `tenant-service` executes a compensating rollback (deletes/marks failed) and returns a clean error.

---

## 5. Infrastructure, Deployment & Cloud Path

### 5.1 Containerization Strategy
- **Go Services:** Multi-stage Dockerfiles (`golang:1.23-alpine` builder → `gcr.io/distroless/static-debian12:nonroot` or `alpine:3.20` non-root user), producing static binaries (`~15–25MB`) with built-in `/healthz` probes.
- **Node.js Service (`doc-ai-service`):** Multi-stage Dockerfile (`node:24-alpine`, `npm ci --omit=dev`, non-root `node` user).
- **Frontend (`HosteeFrontend`):** Multi-stage Dockerfile (`node:24-alpine` `ng build --configuration=production` → `nginx:1.27-alpine` with SPA `try_files` fallback, gzip/brotli, and security headers).

### 5.2 Local Development (`docker-compose.yml`)
- Single root `docker-compose.yml` launches: `postgres` (16-alpine), `redis` (7-alpine), `api-gateway`, `auth-service`, `tenant-service`, `pms-core-service`, `doc-ai-service`, and `frontend`.
- Internal bridge network `hostee-net`: only `api-gateway` (`:8080`) and `frontend` (`:4200`) expose host ports by default; internal services remain isolated on `hostee-net`.

### 5.3 Cloud Deployment & Kubernetes Evolution Path
- **MVP Cloud Architecture (Weeks 1–12):**
  - **Compute:** **Google Cloud Run** or **AWS ECS Fargate** (zero cluster-ops overhead, native autoscaling, per-service IAM roles, private VPC connector).
  - **Database & Cache:** Managed PostgreSQL (Cloud SQL / Amazon RDS Multi-AZ) + Managed Redis (Memorystore / ElastiCache).
  - **Registry & CI/CD:** GitHub Actions → GHCR / Artifact Registry / ECR → immutable SHA-tagged rollouts with automated rollback on `/readyz` failure.
- **Future Kubernetes Path (Post-MVP):**
  - Because all services are stateless 12-factor OCI containers with `/healthz`, `/readyz`, `/metrics`, and externalized env config, migrating to **GKE / EKS** requires **zero application code changes**—only adding Helm charts/Kustomize manifests (`Deployment`, `Service`, `HPA`, `Ingress`/`Gateway API`, `NetworkPolicy`, and `ExternalSecret`).

---

## 6. Security Architecture

| Security Control | Remediation of Audit Finding | Target Implementation |
|---|---|---|
| **Authentication** | Eliminates hardcoded frontend credentials (`auth.service.ts`) & missing backend `login`/`me` | `auth-service` issues asymmetric **JWT (`RS256`/`EdDSA`, 15m TTL)** + **HttpOnly/Secure/SameSite=Lax** rotating Refresh Cookie (7d). Public `/auth/register` self-role assignment removed. |
| **Authorization & Tenant Isolation** | Eliminates open `/api/tenants`, `SUPER_ADMIN` self-registration, and duplicate unguarded `/superadmin` Angular route | `api-gateway` verifies JWT signature + Redis JTI blocklist; injects verified `X-Tenant-ID`, `X-User-ID`, `X-User-Role`. Angular implements `authGuard` + `roleGuard(['SUPER_ADMIN'])`. Every `pms-core` query filters by `X-Tenant-ID`. |
| **Service-to-Service Security** | Prevents spoofing internal headers | Internal services are unreachable from the public internet (private VPC/Docker network) and validate an internal HMAC/shared service token or mTLS (in K8s) for `/internal/*` endpoints. |
| **Secrets Management** | Eliminates `"fallback_secret"` & hardcoded Compose passwords | Fail-fast startup checks on missing secrets; secrets stored in Cloud Secret Manager / GitHub Encrypted Secrets; `.env` strictly local & gitignored. |
| **Rate Limiting** | Protects against brute force & enumeration | Redis token-bucket at `api-gateway`: e.g., `10 req/min/IP` on `/auth/login`, `300 req/min/tenant` on PMS APIs. |
| **Input Validation** | Stops unvalidated `req.body` & raw Prisma 500s | Strict schema validation (`go-playground/validator` in Go, `zod` in Node) returning structured `400 Bad Request` field errors. |
| **CORS & Headers** | Fixes open `app.use(cors())` (`*`) | Explicit origin allowlist from `ALLOWED_ORIGINS` env var; gateway & Nginx enforce `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `HSTS`, `CSP`. |
| **Audit Logging** | Fixes missing trace of destructive tenant deletes | Append-only `audit_events` table recording `actor_id`, `tenant_id`, `action`, `target_id`, `ip`, `request_id`, `timestamp` on auth, tenant CRUD, role changes, and check-in/out overrides. |

---

## 7. Reliability & Resilience

- **Timeouts:** Explicit `context.WithTimeout` on every Go HTTP handler (`5s`), outbound HTTP client (`3s`), and PostgreSQL query (`2s–5s`). Frontend `ApiClientService` enforces `API_CONFIG.timeoutMs` (`15000ms`) via RxJS `timeout()`.
- **Retries & Circuit Breakers:**
  - Bounded exponential backoff (max 2 retries with jitter) **only** on idempotent internal `GET` calls (`auth-service -> tenant-service`).
  - Lightweight circuit breaker (`sony/gobreaker`) around external third-party APIs (Stripe, LLM provider in `doc-ai-service`) so third-party outages fail fast without exhausting worker pools.
- **Idempotency:** `Idempotency-Key` header required on `POST /reservations`, `POST /tenants`, and payment/checkout calls, backed by Redis/DB idempotency records (`24h` TTL).
- **Graceful Shutdown:** All Go and Node services trap `SIGTERM`/`SIGINT`, fail `/readyz`, wait for active requests to drain (`10s` grace), and close Postgres/Redis pools cleanly.
- **Health Checks:**
  - `/healthz`: Process alive (`200 OK`).
  - `/readyz`: Executes `pgxPool.Ping` (`SELECT 1`) and `redis.Ping` with `1s` timeout; returns `503` if degraded.
- **Backups & DR:** Automated daily PostgreSQL snapshots + Write-Ahead Log (WAL) point-in-time recovery (PITR) with `7–30` day retention; monthly restore drill verified against staging. Target **RPO <= 15 minutes**, **RTO <= 1 hour**.

---

## 8. Observability Architecture

- **Structured Logging:** JSON stdout logs (`log/slog` in Go, `pino` in Node) containing `ts`, `level`, `service`, `request_id`, `trace_id`, `tenant_id`, `user_id`, `method`, `path`, `status`, `duration_ms`.
- **Distributed Tracing & Request Correlation:** `api-gateway` generates/forwards `X-Request-Id` and W3C `traceparent` (OpenTelemetry SDK) across HTTP calls and SQL queries.
- **Metrics:** Each service exposes `/metrics` in Prometheus format (request rate, error rate, duration histograms, Go runtime goroutines, DB pool active/idle connections, Redis hit/miss).
- **Failure Diagnosis Workflow:**
  1. Angular `ErrorInterceptor` displays `requestId` in toast/error state when an API call fails.
  2. Engineer searches centralized logs (Cloud Logging / Loki) by `request_id` or `tenant_id`.
  3. Trace view links Gateway → Auth → PMS Core → exact failing SQL/validation step without reproducing locally.
