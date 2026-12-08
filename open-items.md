<!-- open-items-schema: v2 -->
# Open Items

Consolidated backlog of pending development items, reconciled against the **Functional Requirements** specification, the **Implementation Plan**, and the current **codebase state**.

**Last updated:** 2026-06-01 · **Decision register:** [docs/decisions/](docs/decisions/README.md)
**Product code:** `backend/`, `frontend/src/` · **Prototype:** `demo/`

<details><summary>Legend</summary>

- `[x]` implemented in product and verified · `[ ]` everything else
- `Impl` product · `Proto` prototype only · `Spec` spec only · `TBD` missing or contested decision
- 🔄 partial · ♻️ rework (superseded decision) · 🔮 future phase · ⛔ obsolete / absorbed
- `ADR-NNNN` governing decision → [register](docs/decisions/README.md)

</details>

---

## 🧩 Module A — Core API
Foundation layer: REST endpoints, authentication, and request/response contracts.

### Authentication & Authorization
- [x] ~~**FR-API-001: JWT-based authentication**~~ — `Impl` · ADR-0001 · done (2026-05-10). `POST /auth/token/` returns access + refresh tokens.
- [x] ~~**FR-API-002: Token refresh endpoint**~~ — `Impl` · ADR-0001 · done (2026-05-10). `POST /auth/token/refresh/` with sliding expiry.
- [ ] **FR-API-003: Role-based access control (admin / editor / viewer)** 🔄 — `Impl` · ADR-0003 · Done: `User` model exists. Missing: `role` enum and per-endpoint permission checks.
- [ ] **FR-API-003-OLD: Boolean is_admin / is_editor flags on User** ♻️ — `Impl` · ADR-0002 → ADR-0003 · Today: hardcoded boolean columns on User model → Target: dynamic permissions matrix (FR-API-003). Remove legacy boolean flags.
- [ ] **FR-API-004: API key support for machine-to-machine calls** — `Spec` · ADR-0001 · Requires `rest_framework_api_key` or equivalent. Lower priority than RBAC.

### Data Endpoints
- [x] ~~**FR-API-005: `GET /items/` list with pagination**~~ — `Impl` · ADR-0001 · done (2026-05-15). Cursor-based pagination, 50 items/page.
- [x] ~~**FR-API-006: `POST /items/` create**~~ — `Impl` · ADR-0001 · done (2026-05-15). Validates required fields, returns 201 with `Location` header.
- [ ] **FR-API-007: `PATCH /items/{id}/` partial update** 🔄 — `Impl` · ADR-0001 · Done: stub endpoint, only `status` is writable. Missing: extend to all editable fields.
- [ ] **FR-API-008: Bulk status update `POST /items/bulk-update/`** — `Spec` · ADR-0001 · Needed for batch automation workflows.
- [ ] **FR-API-009: OpenAPI 3.0 schema auto-generation** — `Spec` · ADR-0001 · Add `drf-spectacular` and expose `/schema/swagger-ui/`.

---

## 🎨 Module B — Frontend Dashboard
Vue 3 SPA consuming the Core API. Displays items, allows inline editing, and shows progress analytics.

### Item List & Editing
- [x] ~~**FR-FE-001: Item list view [M1]**~~ — `Impl` · ADR-0001 · done (2026-05-20). `ItemList.vue` renders paginated cards. Handles loading/empty/error states.
- [x] ~~**FR-FE-002: Status badge component [M1]**~~ — `Impl` · ADR-0001 · done (2026-05-20). Color-coded pill: Open (blue), In Progress (amber), Done (green), Future (grey).
- [x] ~~**FR-FE-003: Inline checkbox toggle [M2]**~~ — `Impl` · ADR-0001 · done (2026-05-28). Optimistic UI update; reverts on API error.
- [ ] **FR-FE-004: Full edit form modal [M2]** 🔄 — `Impl` · ADR-0001 · Done: `EditModal.vue` exists. Missing: title/description fields are read-only; wire up `PATCH /items/{id}/`.
- [ ] **FR-FE-005: Search & filter bar [M3]** — `Spec` · ADR-0001 · Needs free-text search + status filter chips + clear button.
- [ ] **FR-FE-006: Sort controls [M3]** — `Spec` · ADR-0001 · Sort by: manual order, status, alphabetical, due date.

### Analytics & Progress
- [x] ~~**FR-FE-007: Global progress bar [M3]**~~ — `Impl` · ADR-0001 · done (2026-06-01). Calculated from `done / total` across all items. Shown in the header.
- [ ] **FR-FE-008: Per-module mini progress bar [M3]** — `Spec` · ADR-0001 · Requires grouping items by `module` field in the API response.
- [ ] **FR-FE-009: KPI summary cards [M4]** — `Spec` · ADR-0001 · Cards for: total items, open, in-progress, blocked, done this week.

---

## ⚙️ Module C — Background Workers
Async processing for notifications, scheduled exports, and cleanup tasks.

- [ ] **FR-WRK-001: Email notifications on item assignment** — `Spec` · ADR-0001 · Requires task queue (Celery or equivalent) and email backend configuration.
- [ ] **FR-WRK-002: Daily digest report** — `Spec` · ADR-0001 · Scheduled task (cron) that emails a summary of open/overdue items to team leads.
- [ ] **FR-WRK-003: Auto-archive done items older than 90 days** — `Spec` · ADR-0001 · Periodic cleanup task. Needs soft-delete `archived_at` field on model.
- [x] ~~**FR-WRK-004: Async CSV export**~~ — `Impl` · ADR-0005 · done (2026-05-30). `POST /exports/` creates a background job; `GET /exports/{id}/` polls status; download link in response when ready.

---

## 🔐 Security
Security policies, reverse proxy configuration, and authentication safeguards.

- [x] ~~**SEC-001: HTTPS enforced in production**~~ — `Impl` · ADR-0001 · done (2026-05-10). Configured at reverse-proxy level (Nginx). `SECURE_SSL_REDIRECT=True` in Django settings.
- [x] ~~**SEC-002: CSRF protection**~~ — `Impl` · ADR-0001 · done (2026-05-10). `CsrfViewMiddleware` active; SPA sends `X-CSRFToken` header on mutations.
- [ ] **SEC-003: Two-factor authentication (TOTP)** — `Spec` · ADR-0001 · Required for admin accounts. Evaluate `django-otp` or SSO integration.
- [ ] **SEC-004: Audit log (who changed what and when)** — `Spec` · ADR-0001 · `django-simple-history` or custom `AuditEvent` model with actor, action, timestamp, diff.
- [ ] **SEC-005: Content Security Policy (CSP) header** — `Spec` · ADR-0001 · Add strict CSP to prevent XSS. Use `django-csp`.

---

## 🚀 Infrastructure & DevOps
Containerization, orchestration, deployment pipelines, and operational monitoring.

- [x] ~~**INF-001: Docker multi-stage build**~~ — `Impl` · ADR-0001 · done (2026-05-12). `Dockerfile` with builder → runtime stages. Final image < 200 MB.
- [x] ~~**INF-002: docker-compose for local development**~~ — `Impl` · ADR-0001 · done (2026-05-12). Services: `api`, `db` (PostgreSQL), `redis`, `worker`.
- [ ] **INF-003: Kubernetes manifests (production)** — `Spec` · ADR-0001 · Need Deployment, Service, Ingress (TLS), ConfigMap, Secret, HorizontalPodAutoscaler.
- [ ] **INF-004: CI/CD pipeline** — `Spec` · ADR-0001 · Define GitHub Actions workflow: lint → test → build image → push to registry → deploy to staging.
- [ ] **INF-005: Automated database backups** — `Spec` · ADR-0001 · Daily pg_dump to object storage (S3-compatible) with 30-day retention.
- [ ] **INF-006: Uptime monitoring & alerting** — `Spec` · ADR-0001 · Integrate with an uptime service; alert on `/healthz` failures.

---

## 🧪 Testing
Automated test suites, coverage gates, and quality assurance.

- [x] ~~**TST-001: Unit tests (Core API models)**~~ — `Impl` · ADR-0001 · done (2026-05-15). 22/22 PASSED. Covers `Item` model validation, status transitions, and `__str__` representations.
- [x] ~~**TST-002: Integration tests (Auth endpoints)**~~ — `Impl` · ADR-0001 · done (2026-05-20). 14/14 PASSED. Token obtain, refresh, expiry, and invalid credentials.
- [x] ~~**TST-003: Integration tests (Item CRUD)**~~ — `Impl` · ADR-0001 · done (2026-05-28). 31/31 PASSED. List, create, partial update, permission checks per role.
- [ ] **TST-004: E2E tests (Playwright)** — `Spec` · ADR-0001 · Critical paths to cover: login, create item, toggle status, export CSV.
- [ ] **TST-005: Test coverage gate ≥ 80%** 🔄 — `Impl` · ADR-0001 · Done: 62% coverage across Core API and auth. Missing: background worker tasks and bulk-update endpoint.
- [ ] **TST-006: Performance/load tests** — `Spec` · ADR-0001 · Target: `GET /items/` must respond < 300 ms at 200 concurrent users.

---

## 🔮 Future Phase (v2.0 — Advanced Automation)
Items explicitly planned for a future release. Not counted as missing for v1.0.

- [ ] **FUT-001: Webhooks (outbound events on item status change)** 🔮 — `Spec` · ADR-0001 · `POST` to configurable URL on created, updated, done.
- [ ] **FUT-002: Public read-only shareable board** 🔮 — `Spec` · ADR-0001 · Generate a time-limited public link to a filtered board view (no auth required).
- [ ] **FUT-003: Slack / Microsoft Teams integration** 🔮 — `Spec` · ADR-0001 · Post daily digest and assignment notifications to a configured channel.
- [ ] **FUT-004: Import from GitHub Issues / Linear / Jira** 🔮 — `Spec` · ADR-0001 · One-time or scheduled sync of external tickets into the local board.
- [ ] **FUT-005: Mobile app (PWA)** 🔮 — `Spec` · ADR-0001 · Explicitly out of scope for v1.0; re-evaluate in v2.0 planning.

---

## 🗄️ Archive
Obsolete or absorbed items retained for historical provenance.

- [ ] ~~**FR-API-010: Synchronous CSV export via HTTP**~~ ⛔ — `Impl` · ADR-0004 → ADR-0005 · Absorbed by async worker export FR-WRK-004 (2026-05-30).
