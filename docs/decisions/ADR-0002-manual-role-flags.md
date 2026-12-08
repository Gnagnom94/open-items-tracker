---
id: ADR-0002
title: Manual Role Flags on User Model
status: superseded
date: 2026-05-10
source: open-items.md
---
# ADR-0002 — Manual Role Flags on User Model

## Context
Early prototype authentication implemented permissions using discrete boolean flags (`is_admin`, `is_editor`) directly on the `User` model.

## Decision
Store role privileges as hardcoded boolean columns on the User entity for quick Milestone 1 prototyping.

## Consequences
Simple to implement initially, but does not scale to granular permissions, custom roles, or viewer-only access across diverse endpoints.

## Note
Superseded by ADR-0003 for dynamic RBAC.
