---
id: ADR-0004
title: 2FA with authenticator apps (TOTP)
status: accepted
date: 2025-10-20
source: docs/calls/2025-09-15_kickoff.md
supersedes: [ADR-0003]
---
# ADR-0004 — 2FA with authenticator apps (TOTP)

## Context
SMS codes are costly and vulnerable to SIM swapping (see ADR-0003).

## Decision
Use time-based one-time passwords from any authenticator app, with recovery codes.

## Consequences
No per-message cost. Users need an authenticator app; recovery codes must be shown once.
