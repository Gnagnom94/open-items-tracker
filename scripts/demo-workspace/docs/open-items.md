<!-- open-items-schema: v2 -->
# Open Items — Demo Project

**Last updated:** 2025-12-12 · **Decision register:** [docs/decisions/](decisions/README.md)

## 👤 User Management

Handles registration, authentication, and profile management.

- [x] ~~**UM-1: User registration with email verification**~~ — `Impl` · ADR-0001 · done (2025-10-01). Implemented with Django allauth.
- [ ] **UM-2: OAuth2 login (Google, GitHub)** 🔄 — `Impl` · ADR-0002 · Done: Google. Missing: GitHub.
- [ ] **UM-3: Dark mode preference sync** — `Spec` · Stored locally only; not synced yet.
- [ ] **UM-4: Profile avatar upload** — `TBD` · Storage provider still to be chosen.

### Account Settings

- [x] ~~**UM-5: Password change flow**~~ — `Impl` · done (2025-10-15). With email notification.
- [ ] **UM-6: Two-factor authentication (2FA)** 🔮 — `Spec` · ADR-0004 · Planned for Q2 2026.
- [ ] **UM-7: Account deletion with data export** — `Spec` · ADR-0005 · Not implemented.

---

## 📊 Dashboard & Analytics

Main analytics dashboard with KPI cards and charts.

- [x] ~~**DSH-1: Monthly active users chart**~~ — `Proto` · done (2025-11-01). Chart.js line chart.
- [ ] **DSH-2: Revenue tracker card** — `Proto` · Clicked through in the mockup only.
- [ ] **DSH-3: Team velocity chart (burn-down)** — `Spec` · Not implemented.

---

## 🔒 Security & Compliance

Security hardening and compliance requirements.

- [x] ~~**SEC-1: Rate limiting on auth endpoints**~~ — `Impl` · done (2025-09-20). Django-ratelimit.
- [ ] **SEC-2: Content Security Policy (CSP) header** — `Spec` · Not configured.
- [ ] **SEC-3: GDPR data export endpoint** — `Spec` · ADR-0005 · Not implemented.

---

## 🧪 Testing

- [x] ~~**TST-1: Unit tests for user model**~~ — `Impl` · done (2025-10-01). 95% coverage.
- [x] ~~**TST-2: Integration tests for auth flow**~~ — `Impl` · done (2025-10-15). Pytest + factory_boy.
- [ ] **TST-3: Load tests for dashboard endpoint** — `Spec` · Not implemented.
