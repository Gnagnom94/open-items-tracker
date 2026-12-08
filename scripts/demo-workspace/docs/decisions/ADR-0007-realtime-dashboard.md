---
id: ADR-0007
title: Real-time dashboard via WebSockets
status: rejected
date: 2025-11-20
source: docs/calls/2025-12-10_client-sync.md
supersedes: []
---
# ADR-0007 — Real-time dashboard via WebSockets

## Context
Live KPIs were requested for the dashboard.

## Decision
Push dashboard updates over WebSockets.

## Consequences
Rejected: hourly refresh is enough for the KPIs involved.
