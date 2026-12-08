---
id: ADR-0003
title: SMS one-time codes for 2FA
status: superseded
date: 2025-09-15
source: docs/calls/2025-09-15_kickoff.md
supersedes: []
---
# ADR-0003 — SMS one-time codes for 2FA

## Context
The client asked for a second factor on admin accounts.

## Decision
Send a one-time code by SMS at login.

## Consequences
Per-message cost; SIM-swap exposure.
