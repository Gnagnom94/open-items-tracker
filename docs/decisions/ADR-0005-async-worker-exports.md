---
id: ADR-0005
title: Asynchronous Background Exports via Worker Queue
status: accepted
date: 2026-05-28
source: open-items.md
supersedes: [ADR-0004]
---
# ADR-0005 — Asynchronous Background Exports via Worker Queue

## Context
Generating CSV exports synchronously degrades web process performance and times out on large item backlogs.

## Decision
Offload export generation to Celery workers: `POST /exports/` initiates an async job, `GET /exports/{id}/` returns status and download URL upon completion.

## Consequences
Requires Celery and Redis. The legacy synchronous endpoint is deprecated and absorbed.

## Note
Supersedes ADR-0004.
