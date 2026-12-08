---
id: ADR-0001
title: Baseline Architecture and Core Requirements
status: accepted
date: 2026-05-01
source: open-items.md
supersedes: []
---
# ADR-0001 — Baseline Architecture and Core Requirements

## Context
Initial technical analysis and project scoping for the Open Items web application. The platform requires a reliable REST API, an interactive SPA frontend, background job processing, and containerized deployment.

## Decision
Adopt a full-stack architecture based on:
- Backend: Django REST Framework with JWT authentication and PostgreSQL.
- Frontend: Vue 3 Composition API SPA with Vite.
- Background tasks: Celery worker queue with Redis broker.
- Infrastructure: Docker multi-stage containers and docker-compose for local development.

## Consequences
All core API endpoints, Vue components, background workers, security policies, and test suites are governed by this baseline specification.

## Note
Baseline specification governing all v1.0 foundational requirements.
