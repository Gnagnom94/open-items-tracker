---
id: ADR-0004
title: Synchronous CSV Export via Core API
status: superseded
date: 2026-05-12
source: open-items.md
---
# ADR-0004 — Synchronous CSV Export via Core API

## Context
Initial design for item export generated CSV files synchronously inside the Django request/response cycle.

## Decision
Expose `GET /items/export/` returning CSV content directly in the HTTP response.

## Consequences
Large datasets cause HTTP gateway timeouts (504) and block web worker threads.

## Note
Superseded by ADR-0005.
