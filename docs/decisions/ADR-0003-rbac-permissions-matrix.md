---
id: ADR-0003
title: Dynamic Role-Based Access Control and Permissions Matrix
status: accepted
date: 2026-05-25
source: open-items.md
supersedes: [ADR-0002]
---
# ADR-0003 — Dynamic Role-Based Access Control and Permissions Matrix

## Context
The application needs structured user roles (admin, editor, viewer) with per-endpoint permission enforcement rather than coarse boolean flags.

## Decision
Implement a role enum and dedicated DRF permission classes (`IsAdminRole`, `IsEditorRole`, `IsViewerRole`). Deprecate the legacy boolean columns on the User model.

## Consequences
Existing prototype boolean flags must be refactored into the new role enum. Backlog item FR-API-003-OLD is marked as rework ♻️.

## Note
Supersedes ADR-0002.
